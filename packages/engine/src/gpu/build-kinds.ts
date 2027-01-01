// What a build of a template draws, from its permutation and state: whether it reads the sun's
// shadow, and how many color targets it draws into. The file loads no shader files, so the modules
// of both GPU paths share it.

import {
	PERMUTATION_CASTER,
	PERMUTATION_MOTION,
	PERMUTATION_PREPASS,
	PERMUTATION_RECEIVE_SHADOWS,
	PERMUTATION_WEIGHTED,
	STATE_CLOUD_SHADOWS_ONLY,
	TEMPLATE_WEIGHTED_DEPTH,
} from '../generated/gpu';

/** True for a build that shades a surface that receives shadows. */
export function readsSun(permutation: number): boolean {
	const shades = PERMUTATION_PREPASS | PERMUTATION_CASTER | PERMUTATION_MOTION;
	return (permutation & PERMUTATION_RECEIVE_SHADOWS) !== 0 && (permutation & shades) === 0;
}

/** True for a pipeline whose surface takes the shadows of the sky's clouds and no other. */
export function cloudsOnly(permutation: number, stateFlags: number): boolean {
	return (stateFlags & STATE_CLOUD_SHADOWS_ONLY) !== 0 && readsSun(permutation);
}

/**
 * True for a pipeline of the weighted layer, which draws into a second target too, its coverage sum
 * in one 16-bit float: the builds of the weighted bit, and the depth copy that draws first in the
 * layer's pass, which writes no color.
 */
export function drawsTwoColors(template: number, permutation: number): boolean {
	return (permutation & PERMUTATION_WEIGHTED) !== 0 || template === TEMPLATE_WEIGHTED_DEPTH;
}
