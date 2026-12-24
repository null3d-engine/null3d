// The kinds of lighting that a page can leave out of its materials' shaders, as `createEngine`'s
// `leaveOut` names them.

/** The kinds of lighting that a page can leave out. */
export const LEFT_OUT_PARTS = [
	'area_lights',
	'environment',
	'screen_light',
	'shadow_catcher',
] as const;

/**
 * A kind of lighting that a page can leave out of its materials' shaders.
 * @category api/engine
 */
export type LeftOutPart = (typeof LEFT_OUT_PARTS)[number];
