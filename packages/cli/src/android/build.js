// null3d build android: builds the sketch for the native target, stages it into the Android app,
// and runs Gradle for a debug APK or a release AAB.
import { readOptions, UsageError } from '../args.js';
import { shownPath } from '../text.js';
import { prepareAndroidDependency, runGradle } from './gradle.js';
import { stageOkhttpNotices } from './okhttp.js';
import { projectRoot, requireAndroid } from './project.js';
import { buildNativeSketch, stageScene } from './sketch.js';

const ABIS = ['arm64-v8a', 'x86_64'];

const OPTIONS = /** @type {const} */ ({
	abi: { type: 'string', default: 'arm64-v8a' },
	release: { type: 'boolean', default: false },
	sketch: { type: 'string', default: 'src/sketch.ts' },
	'shader-list': { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli build android [options]

Builds the project's sketch for Android with the Android library, stages its files into the app and
runs Gradle. Without --release it writes a debug APK for tests. With --release it writes a release
AAB for the store.

Options:
  --release             Write a release AAB instead of a debug APK
  --abi <name>          The processor ABI: arm64-v8a (default) or x86_64
  --sketch <path>       The sketch module, from the project folder (src/sketch.ts)
  --shader-list <file>  The permutation word list to ship (shader-permutations.txt, when present)
  --help, -h            Show this help.

The app in android/ must exist. Run bunx @null3d/cli add android once to write it.
android/app/src/main/assets is generated and overwritten each time; keep your own files outside
that folder.
The sketch build uses the installed null3D Vite plugin with the sketch and asset options; custom
plugins and resolve aliases in the project's vite.config.ts are not carried into it.`;

/**
 * @param {readonly string[]} args
 */
export function parseBuildArgs(args) {
	const values = readOptions(args, OPTIONS);
	if (!ABIS.includes(values.abi))
		throw new UsageError(`--abi takes ${ABIS.join(' or ')}, not "${values.abi}"`);
	return {
		abi: values.abi ?? 'arm64-v8a',
		release: values.release,
		sketch: values.sketch,
		shaderList: values['shader-list'],
		help: values.help,
	};
}

/**
 * Builds the app and returns the artifact path.
 *
 * @param {{
 *   root?: string,
 *   abi?: string,
 *   release?: boolean,
 *   sketch?: string,
 *   shaderList?: string,
 *   verbose?: boolean,
 * }} [options]
 */
export async function buildAndroidProject({
	root = projectRoot(),
	abi = 'arm64-v8a',
	release = false,
	sketch = 'src/sketch.ts',
	shaderList,
	verbose = true,
} = {}) {
	const paths = requireAndroid(root);
	const dependency = prepareAndroidDependency({ root, abi, release });
	if (verbose) console.log(`Android library ${dependency.aar} for ${abi}`);
	const built = await buildNativeSketch({
		root,
		out: paths.scene,
		nativeLibrary: dependency.nativeLibrary,
		sketch,
		shaderList,
		urlSwitches: !release,
	});
	if (verbose)
		console.log(
			`Built ${built.manifest.assets.length} sketch files${built.listFile ? ` for ${built.listFile}` : ''}`,
		);
	stageScene({ out: paths.scene, assets: paths.assets });
	stageOkhttpNotices({ app: paths.app, assets: paths.assets });
	const artifact = await runGradle({ root, abi, maven: dependency.maven, release });
	return { artifact, paths, abi, release, dependency, manifest: built.manifest };
}

/**
 * @param {readonly string[]} args
 */
export async function run(args) {
	const options = parseBuildArgs(args);
	if (options.help) {
		console.log(HELP);
		return 0;
	}
	const result = await buildAndroidProject(options);
	console.log(
		`Wrote ${options.release ? 'release AAB' : 'debug APK'} ${shownPath(result.artifact)}`,
	);
	return 0;
}
