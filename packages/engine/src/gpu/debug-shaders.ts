// The shaders that only debug drawing uses, in development builds: the debug lines, the debug views
// and the lit channels. Each sits in a module of its own for each GPU path, which the thread that
// draws loads the first time that a line or a view needs it. So a page that draws none of them
// never evaluates their text.
//
// A pipeline's template holds an empty set of builds until then, and the pipeline waits for the
// module as for a feature's first use. The sketch thread asks for a view's modules before it sets
// the view, so a view whose file does not load never draws.

import type { FirstUseShaders, ShaderVariants } from '../generated/shaders';

declare const __NULL3D_DEV__: boolean | undefined;

/** True in development builds. This file reads the constant itself, so a release build drops the loads. */
const DEV: boolean = typeof __NULL3D_DEV__ === 'undefined' ? true : __NULL3D_DEV__;

/** The language of the builds that a GPU path draws with. */
export type ShaderTarget = 'wgsl' | 'glsl';

/** A module of one shader's builds. */
type DebugModule = Promise<{ readonly SHADERS: object }>;

/** The shaders' names, as the shader manifest gives them. */
export type DebugShaderName =
	| 'debug_lines'
	| 'debug_view'
	| 'light_map_view'
	| 'light_map_view_maps'
	| 'debug_lit_channel'
	| 'debug_lit_channel_maps'
	| 'motion_view';

const LOADS: Record<ShaderTarget, Record<DebugShaderName, () => DebugModule>> | undefined = DEV
	? {
			wgsl: {
				debug_lines: () => import('../generated/shaders-debug-lines-wgsl'),
				debug_view: () => import('../generated/shaders-debug-view-wgsl'),
				light_map_view: () => import('../generated/shaders-light-map-view-wgsl'),
				light_map_view_maps: () => import('../generated/shaders-light-map-view-maps-wgsl'),
				debug_lit_channel: () => import('../generated/shaders-debug-lit-channel-wgsl'),
				debug_lit_channel_maps: () => import('../generated/shaders-debug-lit-channel-maps-wgsl'),
				motion_view: () => import('../generated/shaders-motion-view-wgsl'),
			},
			glsl: {
				debug_lines: () => import('../generated/shaders-debug-lines-glsl'),
				debug_view: () => import('../generated/shaders-debug-view-glsl'),
				light_map_view: () => import('../generated/shaders-light-map-view-glsl'),
				light_map_view_maps: () => import('../generated/shaders-light-map-view-maps-glsl'),
				debug_lit_channel: () => import('../generated/shaders-debug-lit-channel-glsl'),
				debug_lit_channel_maps: () => import('../generated/shaders-debug-lit-channel-maps-glsl'),
				motion_view: () => import('../generated/shaders-motion-view-glsl'),
			},
		}
	: undefined;

/** How a template's builds load. */
interface DebugShader {
	/** The module's name, the shader's and its target. */
	readonly key: string;
	readonly load: () => Promise<FirstUseShaders>;
	readonly name: DebugShaderName;
}

/** The debug shaders of the templates, by the variants that each template holds. */
const HELD = new WeakMap<ShaderVariants, DebugShader>();

/** The modules that loaded or are loading in this thread, by key. */
const modules = new Map<string, Promise<FirstUseShaders>>();
/** How often the load of each module failed in this thread, by key. */
const failures = new Map<string, number>();

/** The address at the end of a browser's message of a module that did not download. */
const ADDRESS = /https?:\/\/[^\s'"]+$/;

/**
 * Loads a module once. A load that failed starts again with the next call. Chrome keeps a failed
 * download for its address and names that address in its message, so a load after a failure then
 * asks for the module at an address with a query of its own.
 */
async function loadModule(key: string, load: () => DebugModule): Promise<FirstUseShaders> {
	try {
		return (await load()).SHADERS as FirstUseShaders;
	} catch (error) {
		const failed = failures.get(key) ?? 0;
		failures.set(key, failed + 1);
		const address = ADDRESS.exec(error instanceof Error ? error.message : '')?.[0];
		if (failed === 0 || address === undefined) throw error;
		const again = new URL(address);
		again.searchParams.set('null3d-retry', String(failed));
		return ((await import(/* @vite-ignore */ again.href)) as Awaited<DebugModule>)
			.SHADERS as FirstUseShaders;
	}
}

/** Loads the module of shader `name` for `target`, or gives the one that this thread holds. */
function loadShader(target: ShaderTarget, name: DebugShaderName): Promise<FirstUseShaders> {
	const key = `${target} ${name}`;
	const held = modules.get(key);
	if (held) return held;
	const load = LOADS?.[target][name];
	if (!load) return Promise.reject(new Error('a release build has no debug shaders'));
	const loading = loadModule(key, load).catch((error: unknown) => {
		modules.delete(key);
		throw new Error(debugFailure(name, error));
	});
	modules.set(key, loading);
	return loading;
}

/** What failed when the module of shader `name` did not load for `reason`. */
const debugFailure = (name: string, reason: unknown): string =>
	`the shader file of the debug drawing '${name}' did not load: ${reason instanceof Error ? reason.message : String(reason)}`;

/** The builds of shader `name`, for a template: empty until `debugShaderOf` loads their module. */
export function debugShader(target: ShaderTarget, name: DebugShaderName): ShaderVariants {
	const variants: ShaderVariants = {};
	HELD.set(variants, { key: `${target} ${name}`, name, load: () => loadShader(target, name) });
	return variants;
}

/** The debug shader whose builds `variants` hold, or undefined for any other shader. */
export const debugShaderOf = (variants: ShaderVariants): DebugShader | undefined =>
	HELD.get(variants);

/**
 * Loads the modules of `names` for `target` into this thread, for a view that the sketch is about
 * to set. Resolves with undefined once the thread holds them all, or with why one did not load.
 */
export function loadDebugShaders(
	target: ShaderTarget,
	names: readonly string[],
): Promise<string | undefined> {
	return Promise.all(names.map((name) => loadShader(target, name as DebugShaderName))).then(
		() => undefined,
		(error: unknown) => (error as Error).message,
	);
}
