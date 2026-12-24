import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { engineVersion } from './shader-cache.ts';

/**
 * Every published package of the @null3d scope, by name. Vite keys its dependency cache by the
 * lockfile and the plugin config, not by the versions that a project installs. A prebundled copy
 * of one of these packages can therefore outlive an upgrade and keep an older engine's build, whose
 * draw-list words then disagree with the engine's binding table. The plugin keeps every package in
 * this list out of the optimizer and resolves it to one copy.
 */
export const NULL3D_PACKAGE_IDS: readonly string[] = [
	'@null3d/baked-light',
	'@null3d/cli',
	'@null3d/cloth',
	'@null3d/controls',
	'@null3d/engine',
	'@null3d/geometry',
	'@null3d/grass',
	'@null3d/impostors',
	'@null3d/particles',
	'@null3d/sound',
	'@null3d/splats',
	'@null3d/terrain',
	'@null3d/three-compat',
	'@null3d/vite-plugin',
	'@null3d/water',
	'@null3d/wind',
];

/** The environment variable that turns the version check off. */
export const NO_VERSION_CHECK = 'NULL3D_NO_VERSION_CHECK';

/** The version in a package's manifest, or undefined when the file names none. */
function versionIn(manifest: string | URL): string | undefined {
	try {
		const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown };
		return typeof version === 'string' && version !== '' ? version : undefined;
	} catch {
		return undefined;
	}
}

/** The version of this plugin package. */
function pluginVersion(): string | undefined {
	return versionIn(new URL('../package.json', import.meta.url));
}

/**
 * Refuses a project whose installed engine and plugin are different versions. The plugin compiles
 * shaders and reads the engine's shader set, so an older plugin beside a newer engine can compile
 * a material against another build's bindings. A check that cannot read either version, or that
 * reads `unknown`, chooses not to compare, since the engine may simply be absent. The environment
 * variable named by `NO_VERSION_CHECK`, set to `1`, skips the check.
 */
export function checkPackageVersions(
	root: string,
	env: Record<string, string | undefined> = process.env,
): void {
	if (env[NO_VERSION_CHECK] === '1') return;
	const plugin = pluginVersion();
	const engine = engineVersion(resolve(root));
	if (plugin === undefined || plugin === 'unknown') return;
	if (engine === 'unknown' || engine === plugin) return;
	throw new Error(
		`null3D: @null3d/vite-plugin is version ${plugin}, but @null3d/engine is version ${engine}. Install every @null3d package at one version. Then delete node_modules/.vite and node_modules/.cache/null3d-shaders, and restart the server. Set ${NO_VERSION_CHECK}=1 to skip this check.`,
	);
}
