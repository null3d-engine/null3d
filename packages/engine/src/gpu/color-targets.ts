// Which pipelines draw into two color targets, for the backends of both GPU paths.

import { PERMUTATION_WEIGHTED, TEMPLATE_WEIGHTED_DEPTH } from '../generated/gpu';

/**
 * True for a pipeline of the weighted layer, which draws into a second target too, its coverage sum
 * in one 16-bit float: the builds of the weighted bit, and the depth copy that draws first in the
 * layer's pass, which writes no color.
 */
export function drawsTwoColors(template: number, permutation: number): boolean {
	return (permutation & PERMUTATION_WEIGHTED) !== 0 || template === TEMPLATE_WEIGHTED_DEPTH;
}
