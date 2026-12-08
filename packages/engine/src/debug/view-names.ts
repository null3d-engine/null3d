// The debug views that the engine draws itself, the modes of its metal environment switch and the
// debug start option, which the page's switch reader takes without the rest of the debug API. An
// add-on registers a view of its own through its feature description, so its name must not take
// one of these views.

/**
 * The engine's own debug views, which `debug.view` and `?view=` take and an add-on's view name
 * cannot take.
 *
 * @category api/debug
 */
export const ENGINE_DEBUG_VIEWS = [
	'lit',
	'normals',
	'depth',
	'wireframe',
	'overdraw',
	'shadows',
	'shadows-local',
	'motion',
	'levels',
	'lightmap',
	'lightmap-direction',
	'lightmap-zero',
	'lightmap-weight',
	'environment-share',
] as const;

/**
 * One of the engine's own debug views.
 *
 * @category api/debug
 */
export type EngineDebugView = (typeof ENGINE_DEBUG_VIEWS)[number];

/** True for a name of one of the engine's own debug views. */
export function isEngineDebugView(name: string): name is EngineDebugView {
	return (ENGINE_DEBUG_VIEWS as readonly string[]).includes(name);
}

/** The modes that `debug.metalEnvironment`, `?metal-env=` and the debug start option take. */
export const METAL_ENVIRONMENT_MODES = ['material', 'off', 'on'] as const;

/** The modes of the metal environment switch as a message lists them: 'material', 'off' or 'on'. */
export const METAL_ENVIRONMENT_LIST = "'material', 'off' or 'on'";

/**
 * A debug view of `debug.view`: the materials' own shading with `'lit'`, one debug shading in
 * place of every material, each pixel's motion with `'motion'`, or each draw's level of detail
 * with `'levels'`. An add-on registers further views in its feature description.
 *
 * @category api/debug
 */
export type DebugView = EngineDebugView;

/**
 * The name that `debug.view` takes: one of the engine's own views, or a view that an add-on
 * feature registers.
 *
 * @category api/debug
 */
export type DebugViewName = DebugView | (string & {});

/**
 * What `debug.metalEnvironment` gives every metal's share of the environment's light: each
 * material's own strength with `'material'`, none with `'off'`, or a strength of at least 1 with
 * `'on'`. A metal is a material whose metalness is above 0.
 *
 * @category api/debug
 */
export type DebugMetalEnvironment = 'material' | 'off' | 'on';

/**
 * The debug view and switches that a development build starts with, before the sketch's setup:
 * `createEngine`'s `debug` option. Each value does what the `debug` call of the same name does. An
 * address switch wins over the value it sets: `?view=`, `?lightmaps=`, `?lightmap-direction=` and
 * `?metal-env=`. A release build ignores them.
 *
 * @category api/debug
 */
export interface DebugStartOptions {
	/** The view that `debug.view` names. */
	view?: DebugViewName;
	/** False draws every material without its light map, as `debug.lightMaps(false)` does. */
	lightMaps?: boolean;
	/** False draws every light map without its direction, as `debug.lightMapDirections(false)` does. */
	lightMapDirections?: boolean;
	/** What every metal's share of the environment's light is, as `debug.metalEnvironment` sets. */
	metalEnvironment?: DebugMetalEnvironment;
}
