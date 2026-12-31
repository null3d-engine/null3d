// glTF models that a project imports with `?optimized`: the plugin runs the asset tool of
// `@null3d/cli` on them, the steps of `bunx @null3d/cli assets optimize`, and the import gives the
// optimized model's address. Results stay in a cache, keyed by the model's files, the tool's
// version and the options, so each model encodes once until one of them changes. The dev server
// serves the cache, and a build writes the files into its assets folder.
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join } from 'node:path';

/** Options of the asset tool, as `assets optimize` takes them. */
export interface AssetOptions {
	/** Add levels of detail to meshes of 64 triangles or more. The default is false. */
	lod?: boolean;
	/**
	 * Write each mesh's finer levels of detail and cluster bands as separate files beside the model,
	 * so the engine draws a coarse first picture at once and takes each finer part as it arrives. It
	 * needs `lod` or `clusters`. The default is false.
	 */
	stages?: boolean;
	/**
	 * Add a tree of cluster patches to each large static mesh of 20,000 triangles or more. The
	 * default is false.
	 */
	clusters?: boolean;
	/**
	 * Keep this share of each mesh's triangles, above 0 and up to 1, as far as `simplifyError`
	 * allows. The default, 1, keeps them all.
	 */
	simplify?: number;
	/**
	 * The most that `simplify` may move a mesh's surface, as a share of the mesh's size. The
	 * default is 0.01.
	 */
	simplifyError?: number;
	/** The largest side of a texture: a power of two up to 4096. The default is 2048. */
	maxTextureSize?: number;
	/** `size` encodes color and data maps in ETC1S, the default; `high` in UASTC. */
	textureQuality?: 'size' | 'high';
	/**
	 * The ring of texels around each UV island of a texture that copies the island's edge, before
	 * the mip levels are made. The rest of the space between islands takes the islands' colors
	 * too, so distant surfaces show no dark seams. 0 leaves that space, and KTX2 inputs, as they
	 * are. The default is 8.
	 */
	texturePadding?: number;
	/**
	 * Add the detail of each material's normal map to the roughness levels of its metal-rough map,
	 * which then takes UASTC, so distant bumpy surfaces do not flicker. The default is true.
	 */
	roughnessBake?: boolean;
	/**
	 * The materials, by name, whose cut-out maps keep plain mip levels, or `'all'`. Name a material
	 * whose own shader grows the map's alpha with distance: with the scaled levels it would grow
	 * twice. The default is none.
	 */
	plainCutOuts?: 'all' | readonly string[];
	/** Compress the model's buffers with meshopt, which the engine decodes on load. Default: true. */
	meshopt?: boolean;
	/**
	 * Give each mesh that encloses space a blocker for software occlusion culling
	 * (`NULL3D_occluder`). The default is true.
	 */
	blockers?: boolean;
	/**
	 * Store the tree that raycasts walk for each mesh part of at least this many triangles
	 * (`NULL3D_mesh_bvh`), or for none with 0. The default is 20,000.
	 */
	bvh?: number;
}

/** The query that asks for an optimized model. */
export const OPTIMIZED_QUERY = 'optimized';

/** An import of an optimized model: a `.glb` or `.gltf` file with the query. */
export const OPTIMIZED_MODEL = /\.(glb|gltf)\?optimized$/;

/** The address prefix and folder name of the optimized files, in the dev server and in a build. */
export const ASSET_FOLDER = 'null3d-assets';

/** The folder of the texture files, which every model shares. */
const TEXTURES = 'textures';

/** What the plugin uses of `@null3d/cli/assets`. */
interface AssetTool {
	VERSION: string;
	DEFAULT_OPTIONS: Required<AssetOptions>;
	namedFiles(path: string): string[];
	defaultJobs(): number;
	encoderPool(size: number): { encode(job: unknown): Promise<unknown>; close(): Promise<void> };
	encodeOnce(encode: (job: unknown) => Promise<unknown>): (job: unknown) => Promise<unknown>;
	optimizeModel(
		path: string,
		options: Required<AssetOptions> & { textureFolder: string },
		encode: (job: unknown) => Promise<unknown>,
	): Promise<{
		glb: Uint8Array;
		files: Map<string, Uint8Array>;
		stages: Map<string, Uint8Array>;
	}>;
}

/** The asset tool, loaded on the first optimized import. */
let tool: Promise<AssetTool> | undefined;

/** The CLI's asset module, which stays out of projects that import no optimized model. */
const TOOL_MODULE = '@null3d/cli/assets';

function loadTool(): Promise<AssetTool> {
	tool ??= (import(/* @vite-ignore */ TOOL_MODULE) as Promise<AssetTool>).catch(() => {
		tool = undefined;
		throw new Error(
			'null3D optimizes models with the asset tool of @null3d/cli, which the project does not install. Add it with bun add -d @null3d/cli.',
		);
	});
	return tool;
}

/** An optimized model in the cache: its folder's key and its file's name. */
export interface CachedModel {
	key: string;
	name: string;
	/** The model file, and the texture files it names, by their paths from the cache's folder. */
	files: string[];
}

/** The cache's folder in a project. */
export const cacheFolder = (root: string) => join(root, 'node_modules/.cache', ASSET_FOLDER);

/**
 * The cache key of a model: the hash of the tool's identity, the options, and each file of the
 * model, its own and those it names.
 */
export function modelKey(identity: string, options: object, files: readonly string[]): string {
	const hash = createHash('sha256').update(`${identity}\n${JSON.stringify(options)}\n`);
	for (const file of files) hash.update(readFileSync(file));
	return hash.digest('hex').slice(0, 16);
}

/**
 * What the asset tool is: the version it reports and a hash of its own code, which is the module the
 * plugin loads and the files that share its name, the WebAssembly file among them. The version alone
 * is not enough, because it changes only at a release: a fix to the tool between releases can change
 * what a model encodes to without changing the key, and the cache would keep serving models that the
 * tool wrote before the fix (code review H-17). A tool whose files cannot be read falls back to the
 * version it reports.
 */
export function toolIdentity(version: string): string {
	try {
		const module = createRequire(import.meta.url).resolve(TOOL_MODULE);
		const code = fileCodeHash(module);
		return code === null ? version : `${version}+${code}`;
	} catch {
		return version;
	}
}

/**
 * A hash of the module at `path` and of the files that share its name, a WebAssembly file among
 * them, or null when they cannot be read. A tool's own file names its siblings, so one name covers
 * the JavaScript that drives it and the module it runs.
 */
export function fileCodeHash(path: string): string | null {
	try {
		const folder = dirname(path);
		const stem = basename(path, extname(path));
		const names = readdirSync(folder)
			.filter((name) => basename(name, extname(name)) === stem)
			.sort();
		// A module that is not there has no code to hash, so the caller falls back rather than keying
		// every model by the same empty hash.
		if (!names.includes(basename(path))) return null;
		const hash = createHash('sha256');
		for (const name of names) hash.update(readFileSync(join(folder, name)));
		return hash.digest('hex').slice(0, 16);
	} catch {
		return null;
	}
}

/** A stage file's name: a plain file name beside the model, as the tool writes it. */
const STAGE_FILE = /^[\w.-]+\.bin$/;

/**
 * The stage files that a model names, by their file names beside it: the files of the levels and
 * the bands that download after it, from `NULL3D_stages` in each node's extras.
 */
function stagesOf(glb: Uint8Array): string[] {
	const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
	const json = JSON.parse(
		new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true))),
	) as {
		nodes?: {
			extras?: { NULL3D_stages?: { levels?: { url?: unknown }[]; bands?: { url?: unknown }[] } };
		}[];
	};
	const out: string[] = [];
	for (const node of json.nodes ?? []) {
		const staged = node.extras?.NULL3D_stages;
		for (const stage of [...(staged?.levels ?? []), ...(staged?.bands ?? [])])
			if (typeof stage.url === 'string' && STAGE_FILE.test(stage.url)) out.push(stage.url);
	}
	return out;
}

/** The textures that a model file names, by their file names. */
function texturesOf(glb: Uint8Array): string[] {
	const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
	const json = JSON.parse(
		new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true))),
	);
	return ((json.images ?? []) as { uri?: string }[])
		.map((image) => image.uri)
		.filter((uri): uri is string => typeof uri === 'string' && uri.startsWith(`../${TEXTURES}/`))
		.map((uri) => uri.slice(`../${TEXTURES}/`.length));
}

/** Models that are optimizing now, by key, so two imports of one model optimize it once. */
const running = new Map<string, Promise<CachedModel>>();

/**
 * Optimizes a model into the cache unless the cache has it, and returns where it is. The model's
 * folder appears whole or not at all, so a stopped run leaves nothing half written.
 */
export async function optimizedModel(
	root: string,
	path: string,
	options: AssetOptions = {},
): Promise<CachedModel> {
	const asset = await loadTool();
	const settings = { ...asset.DEFAULT_OPTIONS, ...options };
	const sources = [path, ...asset.namedFiles(path)];
	const key = modelKey(toolIdentity(asset.VERSION), settings, sources);
	const name = `${basename(path, extname(path))}.glb`;
	const cache = cacheFolder(root);
	const folder = join(cache, key);
	const listed = (glb: Uint8Array): CachedModel => ({
		key,
		name,
		files: [
			`${key}/${name}`,
			...stagesOf(glb).map((file) => `${key}/${file}`),
			...texturesOf(glb).map((file) => `${TEXTURES}/${file}`),
		],
	});
	if (existsSync(join(folder, name))) return listed(readFileSync(join(folder, name)));
	const pending = running.get(key);
	if (pending) return pending;
	const work = (async () => {
		const pool = asset.encoderPool(asset.defaultJobs());
		try {
			const model = await asset.optimizeModel(
				path,
				{ ...settings, textureFolder: `../${TEXTURES}` },
				asset.encodeOnce((job) => pool.encode(job)),
			);
			mkdirSync(join(cache, TEXTURES), { recursive: true });
			for (const [file, bytes] of model.files) writeFileSync(join(cache, TEXTURES, file), bytes);
			const staging = join(cache, `.${key}-${process.pid}`);
			rmSync(staging, { recursive: true, force: true });
			mkdirSync(staging, { recursive: true });
			writeFileSync(join(staging, name), model.glb);
			// A tool older than this plugin writes no stage, and its answer holds no such list.
			for (const [file, bytes] of model.stages ?? []) writeFileSync(join(staging, file), bytes);
			rmSync(folder, { recursive: true, force: true });
			renameSync(staging, folder);
			return listed(model.glb);
		} finally {
			await pool.close();
			running.delete(key);
		}
	})();
	running.set(key, work);
	return work;
}

/** The media type of an optimized file. */
export function assetType(file: string): string {
	if (file.endsWith('.ktx2')) return 'image/ktx2';
	return file.endsWith('.bin') ? 'application/octet-stream' : 'model/gltf-binary';
}

/**
 * A cached file of a project by its path from the cache, such as `textures/<name>.ktx2`, for the
 * dev server. A path of any other shape, which could reach outside the cache, gives nothing.
 */
export function cachedFile(root: string, path: string): Uint8Array | undefined {
	const parts = path.split('/');
	if (parts.length !== 2 || parts.some((part) => !/^[\w-][\w.-]*$/.test(part))) return undefined;
	const file = join(cacheFolder(root), ...parts);
	return existsSync(file) ? readFileSync(file) : undefined;
}
