// The kinds of lighting that a page can leave out of its materials' shaders, as `createEngine`'s
// `leaveOut` names them, and the shader functions that hold each kind's code.

/** The kinds of lighting that a page can leave out. Each names one thing, and no two overlap. */
export const LEFT_OUT_PARTS = [
	'local_lights',
	'area_lights',
	'environment',
	'probes',
	'screen_light',
	'screen_reflections',
	'shadow_catcher',
] as const;

/**
 * A kind of lighting that a page can leave out of its materials' shaders.
 * @category api/engine
 */
export type LeftOutPart = (typeof LEFT_OUT_PARTS)[number];

/**
 * Each shader function that holds lighting code, with the kinds that the page must all leave out
 * before the function gets a body that returns what it returns while the frame has none of them.
 * A function that two kinds share keeps its code while the scene may use either.
 */
const LEFT_OUT_FUNCTIONS: readonly (readonly [name: string, parts: readonly LeftOutPart[]])[] = [
	['cluster_sample', ['local_lights']],
	['area_light', ['area_lights']],
	['clustered_light', ['local_lights', 'area_lights']],
	['environment_radiance', ['environment']],
	['environment_irradiance', ['environment']],
	['probe_light', ['probes']],
	['probe_grid_light', ['probes']],
	['probe_grid_behind', ['probes']],
	['probe_surrounding', ['environment', 'probes']],
	['screen_reflection', ['screen_reflections']],
	['screen_read', ['screen_light', 'screen_reflections']],
	['shadow_catcher', ['shadow_catcher']],
];

/** The names of the shader functions whose code goes when the page leaves out `parts`. */
export function leftOutFunctions(parts: readonly LeftOutPart[]): string[] {
	return LEFT_OUT_FUNCTIONS.filter(([, needs]) => needs.every((part) => parts.includes(part))).map(
		([name]) => name,
	);
}

/** The end of the block that opens at `open`: the index after its closing brace. */
export function blockEnd(source: string, open: number): number {
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		const c = source.charCodeAt(i);
		if (c === 123) depth++;
		else if (c === 125 && --depth === 0) return i + 1;
	}
	return source.length;
}
