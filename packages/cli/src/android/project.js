// The files and settings of one Android app's folder, shared by add, build and run.
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../version.js';

/** The app template that `add android` copies into a project. */
export const ANDROID_TEMPLATE = fileURLToPath(new URL('../../android-template/', import.meta.url));

/** The template text that holds the project's name. */
export const NAME_TOKEN = '{{name}}';
/** The template text that holds the app's id. */
export const APP_ID_TOKEN = '{{appId}}';
/** The template text that holds the version of the null3D Android library. */
export const VERSION_TOKEN = '{{null3dVersion}}';
/** The template text that holds the native UI that sits above the scene. */
export const NATIVE_UI_TOKEN = '{{nativeUiSetup}}';

/** The model name that the app template writes for a game with a score. */
const SCORE_UI = [
	'        scoreView = new TextView(this);',
	'        scoreView.setText("Gems: 0");',
	'        scoreView.setTextColor(0xffffffff);',
	'        scoreView.setTextSize(20f);',
	'        final int padding = Math.round(16f * getResources().getDisplayMetrics().density);',
	'        final int statusBarId = getResources().getIdentifier("status_bar_height", "dimen", "android");',
	'        final int statusBar = statusBarId > 0 ? getResources().getDimensionPixelSize(statusBarId) : 0;',
	'        scoreView.setPadding(padding, padding + statusBar, 0, 0);',
	'        scoreView.setGravity(Gravity.TOP | Gravity.START);',
	'        sceneView.addOverlayView(',
	'                scoreView,',
	'                new FrameLayout.LayoutParams(',
	'                        ViewGroup.LayoutParams.WRAP_CONTENT,',
	'                        ViewGroup.LayoutParams.WRAP_CONTENT),',
	'                false);',
	'        removeMessageListener = sceneView.addMessageListener((name, json) -> {',
	'            if (!"score".equals(name) || scoreView == null) return;',
	'            try {',
	'                Object value = new JSONTokener(json).nextValue();',
	'                scoreView.setText("Gems: " + String.valueOf(value));',
	'            } catch (Exception ignored) {',
	'                // A message that is not JSON leaves the score as it shows.',
	'            }',
	'        });',
].join('\n');

/** The native UI of a project that shows no page message. */
const PLAIN_UI =
	'        // Add native views over the scene with sceneView.addOverlayView(view, touchable).';

/**
 * The folder that holds the project, checked for a package manifest.
 *
 * @param {string} [cwd]
 */
export function projectRoot(cwd = process.cwd()) {
	const root = resolve(cwd);
	const manifest = join(root, 'package.json');
	if (!existsSync(manifest))
		throw new Error(`there is no package.json in ${root}; run the command in the project's folder`);
	return root;
}

/**
 * The project's manifest.
 *
 * @param {string} root
 */
export function projectManifest(root) {
	const manifest = join(root, 'package.json');
	try {
		return JSON.parse(readFileSync(manifest, 'utf8'));
	} catch (error) {
		throw new Error(`cannot read ${manifest}: ${error instanceof Error ? error.message : error}`);
	}
}

/**
 * A project's display name: its package name, or its folder name without a manifest name.
 *
 * @param {string} root
 */
export function projectName(root) {
	const name = projectManifest(root).name;
	return typeof name === 'string' && name.trim() !== '' ? name.trim() : basename(root);
}

/**
 * An Android application id for a project name: lowercase letters and digits under the null3D
 * namespace, with a leading segment when the name starts with a digit.
 *
 * @param {string} name
 */
export function androidAppId(name) {
	let slug = String(name)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '');
	if (slug === '') slug = 'project';
	if (/^\d/.test(slug)) slug = `app${slug}`;
	return `dev.null3d.${slug}`;
}

/**
 * Text with the characters that XML cannot hold replaced.
 *
 * @param {string} text
 */
export function xmlText(text) {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/**
 * Text for an Android string resource: XML characters, and the backslashes and quotes that the
 * resource parser reads. An apostrophe needs its escape or AAPT refuses the string.
 *
 * @param {string} text
 */
export function androidStringText(text) {
	const escaped = text
		.replaceAll('\\', '\\\\')
		.replaceAll("'", "\\'")
		.replaceAll('"', '\\"')
		.replaceAll('\n', '\\n');
	return xmlText(escaped);
}

/**
 * Text inside a single-quoted Groovy string, as settings.gradle writes the project name.
 *
 * @param {string} text
 */
export function gradleText(text) {
	return text.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n');
}

/**
 * True when the project sends a score message, as the game template does. Its Android app then
 * carries the score view over the scene.
 *
 * @param {string} root
 */
export function projectShowsScore(root) {
	for (const file of ['src/sketch.ts', 'src/page.ts']) {
		const path = join(root, file);
		if (!existsSync(path)) continue;
		const text = readFileSync(path, 'utf8');
		if (
			/page\.post\(\s*['"]score['"]/.test(text) ||
			(/startWithFallback|onSketchMessage/.test(text) && /['"]score['"]/.test(text))
		)
			return true;
	}
	return false;
}

/**
 * The project's Android app folder and the folders inside it that the CLI writes.
 *
 * @param {string} root
 */
export function androidPaths(root) {
	const android = join(root, 'android');
	const app = join(android, 'app');
	const cache = join(android, '.null3d');
	return {
		android,
		app,
		source: android,
		manifest: join(app, 'src/main/AndroidManifest.xml'),
		activity: join(app, 'src/main/java/dev/null3d/app/MainActivity.java'),
		assets: join(app, 'src/main/assets'),
		gradle: join(android, 'gradlew'),
		cache,
		scene: join(cache, 'scene'),
		maven: join(cache, 'maven'),
		library: join(cache, 'library'),
		apk: join(app, 'build/outputs/apk/debug/app-debug.apk'),
		aab: join(app, 'build/outputs/bundle/release/app-release.aab'),
	};
}

/**
 * The paths of every file below a folder, relative to it.
 *
 * @param {string} folder
 * @param {string} [prefix]
 * @returns {string[]}
 */
export function filesIn(folder, prefix = '') {
	const files = [];
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
		const path = join(folder, entry.name);
		if (entry.isDirectory()) files.push(...filesIn(path, relative));
		else files.push(relative);
	}
	return files;
}

/**
 * Writes the Android app template into `android/`, once. The developer owns the folder after this.
 *
 * @param {{ root?: string, templates?: string, version?: string }} [options]
 */
export function addAndroid({
	root = projectRoot(),
	templates = ANDROID_TEMPLATE,
	version = VERSION,
} = {}) {
	const paths = androidPaths(root);
	if (existsSync(paths.android))
		throw new Error(
			`${paths.android} already exists. add android writes the folder once; it is yours to edit now. Remove it first if you want a new copy.`,
		);
	const name = projectName(root);
	const values = new Map([
		[APP_ID_TOKEN, androidAppId(name)],
		[VERSION_TOKEN, version],
		[NATIVE_UI_TOKEN, projectShowsScore(root) ? SCORE_UI : PLAIN_UI],
	]);
	mkdirSync(paths.android, { recursive: true });
	for (const file of filesIn(templates)) {
		const source = join(templates, file);
		const target = join(paths.android, file.replace(/^gitignore$/, '.gitignore'));
		mkdirSync(join(target, '..'), { recursive: true });
		const bytes = readFileSync(source);
		const text = bytes.toString('utf8');
		if (bytes.includes(0)) writeFileSync(target, bytes);
		else {
			let written = text;
			const escapedName =
				file === 'settings.gradle'
					? gradleText(name)
					: file === 'app/src/main/res/values/strings.xml'
						? androidStringText(name)
						: name;
			written = written.replaceAll(NAME_TOKEN, escapedName);
			for (const [token, value] of values) written = written.replaceAll(token, value);
			writeFileSync(target, written);
		}
	}
	const gradle = join(paths.android, 'gradlew');
	if (existsSync(gradle)) chmodSync(gradle, 0o755);
	return { ...paths, name, appId: androidAppId(name), version };
}

/**
 * Checks that `android/` exists and returns its paths.
 *
 * @param {string} root
 */
export function requireAndroid(root) {
	const paths = androidPaths(root);
	if (!existsSync(paths.android) || !existsSync(paths.gradle))
		throw new Error(
			`the project has no Android app in ${paths.android}. Run bunx @null3d/cli add android first.`,
		);
	return paths;
}

/**
 * The project's sketch file, relative to its folder.
 *
 * @param {string} root
 * @param {string} [given]
 */
export function sketchPath(root, given = 'src/sketch.ts') {
	const path = resolve(root, given);
	if (!existsSync(path) || !statSync(path).isFile())
		throw new Error(`there is no sketch at ${path}; the project needs ${given}`);
	return path;
}
