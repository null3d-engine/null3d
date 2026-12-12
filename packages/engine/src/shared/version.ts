// The engine's version, and the checks that an add-on runs against it. The engine's own add-ons
// ship in step with the engine and pin the engine version they were built for, so a page that
// mixes versions stops at the import with a message that names both. An add-on from another
// developer ships on its own schedule and declares the range of plugin interfaces it works with,
// so a page stops the same way when its interface lies outside that range. The module reads the
// error class alone, so the start code pays a few hundred bytes and no other file.
import { EngineError } from '../errors/engine-error';
import { DEV } from './dev';

/**
 * The engine version, which the WebAssembly core and this package always share.
 *
 * @category api/engine
 */
export const VERSION = '0.2.12';

/**
 * The key of the engine build that a thread runs, on its global object. Every copy of this module
 * in the thread reads the same entry, so a second build of another version finds the first.
 */
const ENGINE_BUILD = /* @__PURE__ */ Symbol.for('null3d.engineBuild');

/** A reported engine version in words, or that the build reported none. */
function versionText(version: string | undefined): string {
	return version === undefined || version === ''
		? 'an older engine build that reports no version'
		: `null3D ${version}`;
}

/**
 * Claims this thread for `version` of the engine. A second build of another version in the thread
 * throws E1438, and two copies of one version pass. This module calls it as it loads, so a thread
 * that imports two builds fails while it evaluates the second: the sketch module, another dynamic
 * import or a worker's script then fails to load, and the engine reports that failure as the
 * start's error. It never throws as an uncaught error after a page runs.
 */
export function claimEngineBuild(version: string): void {
	const thread = globalThis as { [ENGINE_BUILD]?: string };
	const found = thread[ENGINE_BUILD];
	if (found === undefined) {
		thread[ENGINE_BUILD] = version;
		return;
	}
	if (found === version) return;
	throw new EngineError(
		'E1438',
		`another engine build of null3D ${version} loaded in a thread that runs null3D ${found}.`,
	);
}

/**
 * Checks one engine build's version against this page's. A different version, or none from an
 * older build, throws E1438. The worker check compares a worker's script and core with it.
 */
export function checkEngineVersion(where: string, version: string | undefined): void {
	if (version === VERSION) return;
	throw new EngineError(
		'E1438',
		`${where} runs ${versionText(version)}, and this page runs null3D ${VERSION}.`,
	);
}

/**
 * Checks the two versions that a worker reports: the build of its own script, which every worker
 * sends, and the core's, which a worker that runs a copy of the core sends. A script of another
 * build, a missing script version, or a core of another build throws E1438.
 */
export function checkWorkerVersions(
	where: string,
	scriptVersion: string | undefined,
	coreVersion: string | undefined,
): void {
	checkEngineVersion(where, scriptVersion);
	if (coreVersion === undefined || coreVersion === VERSION) return;
	throw new EngineError(
		'E1438',
		`${where}'s core runs ${versionText(coreVersion)}, and this page runs null3D ${VERSION}.`,
	);
}

// Claims the thread as this module loads, so two engine builds in one thread fail at the import.
claimEngineBuild(VERSION);

/**
 * The version of the plugin interface that an add-on from another developer builds against. It is
 * a whole number, and it changes only when a stable add-on hook changes, never with every engine
 * release. The engine's own add-ons pin the engine version instead.
 *
 * @category api/engine
 */
export const PLUGIN_INTERFACE_VERSION = 1;

/**
 * The plugin interface versions that an add-on from another developer works with: the lowest and
 * the highest, both included.
 *
 * @category api/engine
 */
export interface PluginInterfaceRange {
	/** The lowest plugin interface version that the add-on works with. */
	readonly min: number;
	/** The highest plugin interface version that the add-on works with. */
	readonly max: number;
}

/**
 * Where a thread keeps, in a development build, the handlers that hear each add-on check its
 * version. The sketch's thread names an add-on whose use the page's options make useless, such as
 * @null3d/controls on an engine that takes no input. A thread can hold two copies of this module,
 * one in the engine's code and one in the sketch's bundle, so the handlers live on the thread's
 * global object under a shared symbol, as the error mark does. A production build keeps none.
 */
const ADDONS = /* @__PURE__ */ Symbol.for('null3d.addonsChecked');

/** The thread's handlers, which the first copy of this module to need them makes. */
function addonHearers(): Set<(name: string) => void> {
	const thread = globalThis as { [ADDONS]?: Set<(name: string) => void> };
	thread[ADDONS] ??= new Set();
	return thread[ADDONS];
}

/**
 * Calls `heard` with each add-on that checks its version in this thread from now on, whichever copy
 * of this module it calls. An add-on that checked before is not heard: a module checks once, as it
 * loads, so a check that came earlier belongs to another sketch's load. Returns a function that
 * stops it. Development builds only.
 */
export function onAddonChecked(heard: (name: string) => void): () => void {
	const hearers = addonHearers();
	hearers.add(heard);
	return () => hearers.delete(heard);
}

/** The add-ons that a sketch's module loaded before its runner existed, as `hearAddonsEarly` hears them. */
export interface EarlyAddons {
	/**
	 * Gives `heard` each add-on heard so far, ends this hearing, and hears each later add-on for
	 * `heard`. Returns a function that stops that.
	 */
	hand(heard: (name: string) => void): () => void;
	/** Ends the hearing, for a runner that never asks for it. */
	stop(): void;
}

/**
 * Hears each add-on that checks its version in this thread from now on, for a sketch runner that
 * does not exist yet: a thread that loads the sketch's module before its runner starts hands the
 * runner what the module loaded. Development builds only.
 */
export function hearAddonsEarly(): EarlyAddons {
	const names: string[] = [];
	const stop = onAddonChecked((name) => names.push(name));
	return {
		hand(heard) {
			stop();
			for (const name of names) heard(name);
			return onAddonChecked(heard);
		},
		stop,
	};
}

/**
 * Checks that an add-on, built for `version` of the engine, runs against this engine's version,
 * and throws E1432 when the two differ. An add-on calls it once, as its module loads, with its own
 * package name and version. An add-on from another developer calls `checkPluginInterface` instead,
 * with the range of plugin interface versions that it works with.
 *
 * @param name The add-on's package name, such as `@null3d/controls`.
 * @param version The add-on's version, which is the engine version it was built for.
 *
 * @category api/engine
 */
export function checkAddonVersion(name: string, version: string): void {
	if (DEV) for (const heard of addonHearers()) heard(name);
	if (version === VERSION) return;
	throw new EngineError(
		'E1432',
		`${name} ${version} was built for null3D ${version}, and this page runs null3D ${VERSION}.`,
	);
}

/**
 * Checks that an add-on from another developer works with this engine's plugin interface, and
 * throws E1433 when the declared range does not hold `PLUGIN_INTERFACE_VERSION`. The add-on calls
 * it once, as its module loads, with its own package name and the range it was built for.
 *
 * @param name The add-on's package name, such as `@acme/splats`.
 * @param range The plugin interface versions that the add-on works with, both included.
 *
 * @category api/engine
 */
export function checkPluginInterface(name: string, range: PluginInterfaceRange): void {
	const { min, max } = range;
	if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min)
		throw new EngineError(
			'E1433',
			`${name} declares plugin interface versions ${min} to ${max}, which is no range of whole versions.`,
		);
	if (PLUGIN_INTERFACE_VERSION >= min && PLUGIN_INTERFACE_VERSION <= max) return;
	const built = min === max ? `${min}` : `${min} to ${max}`;
	throw new EngineError(
		'E1433',
		`${name} was built for plugin interface ${built}, and this page has plugin interface ${PLUGIN_INTERFACE_VERSION} (null3D ${VERSION}).`,
	);
}
