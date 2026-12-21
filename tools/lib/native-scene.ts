// The record that ties a built scene to the sources that it came from. The scene build writes it
// beside the scene's files, the staging step copies it into the app with them, and the app build
// compares it with the checkout, so no app packs a scene of other sources. The packed record also
// lets the result of a run on a phone name the scene that it drew.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { readZipEntries, readZipEntryBytes } from './native-16kb';

/** The record's name in the scene's folder. */
export const SCENE_RECORD = 'null3d-scene.json';
/** The folder of the live app that takes a scene, relative to the repository. */
export const STAGED_SCENE = 'platforms/android/live/src/main/assets';
/** The live app's own files, which stay in its folder beside a staged scene. */
export const APP_FILES: ReadonlySet<string> = new Set([
	'boot.js',
	'ci-boot.js',
	'label-probe-entry.js',
	'label-bench.js',
	'network-probe.js',
	'.gitignore',
]);

const RECORD_VERSION = 1;
const BUILD = 'tools/native/build-sketch.ts';
const STAGE = 'tools/native/stage-android-sketch.ts';

/**
 * What every scene is built from: the packages and the crates behind their generated modules, the
 * examples that share code, the installed dependencies' lock, the pinned samples and the build's
 * own code. An input that no scene needs only costs a build too many, and a missing one hides an
 * old scene, so the list names whole folders.
 */
const INPUTS = [
	'packages',
	'crates',
	'examples',
	'bun.lock',
	'package.json',
	'tsconfig.json',
	'tsconfig.web.base.json',
	'Cargo.toml',
	'Cargo.lock',
	'rust-toolchain.toml',
	'tools/samples/lock.json',
	'tools/samples/manifest.json',
	BUILD,
	'tools/lib/native-scene.ts',
	'tools/lib/native-source-map.ts',
	'tools/lib/samples.ts',
	'tools/lib/shader-modules.ts',
	'tools/lib/source-condition.ts',
];
/**
 * What a scene never takes, or takes from the crates: installed packages, Cargo's output, what a
 * package's pack step writes, the shader modules, the shader compiler, which a scene build can make
 * while it runs, tests and Markdown.
 */
const NOT_INPUTS =
	/(^|\/)(node_modules|target|\.[^/]+)$|^packages\/[^/]+\/(lib|docs)$|^packages\/vite-plugin\/dist$|^packages\/engine\/src\/generated\/shader[^/]*$|^target\/app-shaders\/|\.(test\.ts|md)$/;

export interface SceneRecord {
	version: number;
	/** The folder that the build wrote, relative to the repository. */
	out: string;
	/** The build's options without the output folder and the native library. */
	options: string[];
	/** The address of the samples, for a build whose environment set one. */
	samplesBase?: string;
	/** The files and folders beside the shared inputs that this scene reads. */
	extraInputs: string[];
	/** One hash over every input file. */
	inputs: string;
	/** The hash of the native library that the scene holds as the engine's core. */
	library: string;
	/** One hash over every file of the scene but this record. It names the scene. */
	files: string;
}

/** Each file's hash by its path, with `null` for a file that is missing. */
type FileHashes = Map<string, string | null>;

const slashed = (path: string) => path.split(sep).join('/');
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

/** Adds `path` to `files`, or every file below it, apart from the paths that `skipped` names. */
function filesBelow(
	root: string,
	path: string,
	skipped: (path: string) => boolean,
	files: Set<string>,
): void {
	const full = join(root, path);
	if (!statSync(full).isDirectory()) {
		files.add(path);
		return;
	}
	for (const name of readdirSync(full)) {
		const below = path === '' ? name : `${path}/${name}`;
		if (!skipped(below) && existsSync(join(root, below))) filesBelow(root, below, skipped, files);
	}
}

function hashFiles(root: string, files: Iterable<string>): FileHashes {
	const hashes: FileHashes = new Map();
	for (const file of files) {
		const path = join(root, file);
		hashes.set(file, existsSync(path) ? sha256(readFileSync(path)) : null);
	}
	return hashes;
}

/** One hash over the paths and the hashes of a set of files, in the order of their paths. */
function oneHash(hashes: FileHashes): string {
	const lines = [...hashes].map(([path, hash]) => `${path}\0${hash}\n`).sort();
	return sha256(lines.join(''));
}

/** The hashes of a scene's input files as they are now. */
export function sceneInputs(root: string, extraInputs: readonly string[] = []): FileHashes {
	const files = new Set<string>();
	for (const input of INPUTS)
		if (existsSync(join(root, input)))
			filesBelow(root, input, (path) => NOT_INPUTS.test(path), files);
	for (const input of extraInputs) {
		if (existsSync(join(root, input)))
			filesBelow(root, input, (path) => NOT_INPUTS.test(path), files);
		else files.add(input);
	}
	return hashFiles(root, files);
}

/**
 * One hash over a scene's input files as they are now. A record's `inputs` and `extraInputs` tell
 * whether its scene comes from the sources at `root`, which can be another checkout than the one
 * that built the scene.
 */
export function sceneInputHash(root: string, extraInputs: readonly string[]): string {
	return oneHash(sceneInputs(root, extraInputs));
}

/** The hash of one file's bytes. */
export function fileHash(path: string): string {
	return sha256(readFileSync(path));
}

/** The paths of a scene's files in `folder`, without its record and the app's own files. */
export function sceneFiles(folder: string): string[] {
	const files = new Set<string>();
	const skipped = (path: string) =>
		path === SCENE_RECORD || APP_FILES.has(path) || /(^|\/)\.[^/]+$/.test(path);
	filesBelow(folder, '', skipped, files);
	return [...files].sort();
}

const sceneHash = (folder: string) => oneHash(hashFiles(folder, sceneFiles(folder)));

/** The repository's files that the built scripts' source maps name. */
function mappedSources(root: string, folder: string): string[] {
	return sceneFiles(folder)
		.filter((file) => file.endsWith('.js.map'))
		.flatMap((file) => {
			const map = JSON.parse(readFileSync(join(folder, file), 'utf8')) as { sources?: string[] };
			return map.sources ?? [];
		})
		.filter((source) => !source.includes('node_modules/') && existsSync(resolve(root, source)));
}

/** The files of a scene that hold the engine's core, which its manifest names. */
function engineLibraries(folder: string): string[] {
	const manifest = JSON.parse(readFileSync(join(folder, 'null3d-native.json'), 'utf8')) as {
		nativeModules?: { package: string; native: string }[];
	};
	const engine = (manifest.nativeModules ?? []).filter((m) => m.package === '@null3d/engine');
	return [...new Set(engine.map(({ native }) => join(folder, native)))];
}

/**
 * Writes the record of the scene in `folder`. `library` and `inputs` hold the hashes from before
 * the build, so a file that changes while the build runs leaves an old scene and not a wrong
 * record. A source that only the finished scripts name joins them here.
 */
export function writeSceneRecord(
	root: string,
	folder: string,
	library: string,
	inputs: FileHashes,
	build: Pick<SceneRecord, 'options' | 'samplesBase' | 'extraInputs'>,
): SceneRecord {
	const found = mappedSources(root, folder).filter(
		(source) => !inputs.has(source) && !NOT_INPUTS.test(source),
	);
	const extraInputs = [...new Set([...build.extraInputs, ...found])].sort();
	const record: SceneRecord = {
		version: RECORD_VERSION,
		out: slashed(relative(root, folder)),
		...build,
		extraInputs,
		inputs: oneHash(new Map([...inputs, ...hashFiles(root, found)])),
		library,
		files: sceneHash(folder),
	};
	writeFileSync(join(folder, SCENE_RECORD), `${JSON.stringify(record, null, '\t')}\n`);
	return record;
}

function readRecord(folder: string): SceneRecord | null {
	const path = join(folder, SCENE_RECORD);
	if (!existsSync(path)) return null;
	const record = JSON.parse(readFileSync(path, 'utf8')) as SceneRecord;
	return record.version === RECORD_VERSION ? record : null;
}

/** Why an app must not pack a scene. */
export interface SceneFault {
	/** True when a new build from the record's own options cures the fault. */
	old: boolean;
	record: SceneRecord | null;
	/** What is wrong and the commands that cure it. */
	message: string;
}

/** The arguments of Bun that build the record's scene again for `library`. */
function buildCommand(root: string, record: SceneRecord, library: string): string[] {
	const path = slashed(relative(root, library));
	return [BUILD, ...record.options, '--out', record.out, '--library', path];
}

const stageCommand = (record: SceneRecord) => [STAGE, '--source', record.out];

/**
 * Compares the scene in `folder` with the sources at `root` and with the native library that the
 * app packs. The app then holds one build of the engine's core: the scene's record and the scene's
 * own copy must both be that library. Returns null for a scene that the app may pack.
 */
export function sceneFault(root: string, folder: string, library: string): SceneFault | null {
	const shown = slashed(relative(root, folder));
	const record = readRecord(folder);
	if (record === null)
		return {
			old: false,
			record,
			message:
				`${shown} holds no scene with a record of its sources. Build one and stage it:\n` +
				`  bun ${BUILD}\n  bun ${STAGE} --source target/native/creek`,
		};
	const stage = `  bun ${stageCommand(record).join(' ')}`;
	if (sceneHash(folder) !== record.files)
		return {
			old: false,
			record,
			message: `The files in ${shown} are not the ones that the scene build wrote. Stage the scene again:\n${stage}`,
		};
	const packed = fileHash(library);
	const engines = [record.library, ...engineLibraries(folder).map(fileHash)];
	const changed = engines.some((engine) => engine !== packed)
		? 'for another native library than the app packs'
		: sceneInputHash(root, record.extraInputs) !== record.inputs
			? 'from other sources than this checkout holds'
			: null;
	if (changed === null) return null;
	const samples =
		record.samplesBase === undefined ? '' : `VITE_NULL3D_SAMPLES_BASE=${record.samplesBase} `;
	return {
		old: true,
		record,
		message:
			`The scene in ${shown} was built ${changed}. Build it again and stage it:\n` +
			`  ${samples}bun ${buildCommand(root, record, library).join(' ')}\n${stage}`,
	};
}

/** Stops with the fault's message when the app must not pack the scene in `folder`. */
export function refuseOldScene(root: string, folder: string, library: string): SceneRecord {
	const fault = sceneFault(root, folder, library);
	if (fault) throw new Error(fault.message);
	return readRecord(folder) as SceneRecord;
}

/**
 * Brings the staged scene up to date and returns its record. A current scene costs only the
 * hashing. An old one is built and staged again with its own options. `run` starts Bun with the
 * given arguments and environment. A folder with no record, or with files that the build did not
 * write, stops the app build, because nothing tells what belongs there.
 */
export async function refreshScene(
	root: string,
	staged: string,
	library: string,
	run: (args: string[], environment: Record<string, string>) => Promise<void>,
): Promise<SceneRecord> {
	const fault = sceneFault(root, staged, library);
	if (fault?.old && fault.record) {
		const { record } = fault;
		console.log(`${fault.message}\nThis build does both now.`);
		const out = resolve(root, record.out);
		const ready =
			sceneFault(root, out, library) === null &&
			JSON.stringify(readRecord(out)?.options) === JSON.stringify(record.options);
		if (!ready)
			await run(
				buildCommand(root, record, library),
				record.samplesBase === undefined ? {} : { VITE_NULL3D_SAMPLES_BASE: record.samplesBase },
			);
		await run(stageCommand(record), {});
	}
	return refuseOldScene(root, staged, library);
}

/** The hash that names the scene in an app file, or null for an app that packs no record. */
export function packedSceneHash(apk: Buffer): string | null {
	const entry = readZipEntries(apk).find(({ name }) => name === `assets/${SCENE_RECORD}`);
	if (entry === undefined) return null;
	return (JSON.parse(readZipEntryBytes(apk, entry).toString('utf8')) as SceneRecord).files;
}
