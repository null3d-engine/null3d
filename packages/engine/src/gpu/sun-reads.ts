// The two tests of a build that read the sun's soft edges, apart from the joiner that brings the
// code, so a module that names a program's role loads no shader files.

import {
	PERMUTATION_CASTER,
	PERMUTATION_MOTION,
	PERMUTATION_PREPASS,
	PERMUTATION_RECEIVE_SHADOWS,
	STATE_CLOUD_SHADOWS_ONLY,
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
