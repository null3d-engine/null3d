// The key that names a hidden draw's pipeline: the program, the target's formats and sample count,
// the blend and write masks, and the vertex layout, which a driver builds its pipeline for. The
// backend names each installed pipeline's key, so a real draw stops a hidden draw that has not run.

import * as G from '../../generated/gpu';
import { type ProgramRole, programKey, programRole } from './program-bindings';

/** The flags of a pipeline that change the GL state that a driver builds for it. */
const BUILT_FLAGS =
	G.STATE_BLEND |
	G.STATE_BLEND_MIN |
	G.STATE_NO_COLOR_WRITE |
	G.STATE_COLOR_RED_ONLY |
	G.STATE_ALPHA_TO_COVERAGE |
	G.STATE_LINE_LIST |
	G.STATE_CULL_NONE |
	G.STATE_CULL_FRONT |
	G.STATE_MIRRORED |
	G.STATE_NO_DEPTH_WRITE |
	G.STATE_NO_DEPTH_TEST |
	G.STATE_DEPTH_EQUAL |
	G.STATE_DEPTH_OR_EQUAL;

/** The key of the hidden draw of a pipeline from its command's state. */
export function warmDrawKey(
	template: number,
	permutation: number,
	role: ProgramRole,
	colorFormat: number,
	depthFormat: number,
	samples: number,
	flags: number,
	vertexFormat: number,
	offsetUnits: number,
	offsetFactor: number,
): string {
	return `${programKey(template, permutation, role)}/${colorFormat}/${depthFormat}/${samples}/${flags & BUILT_FLAGS}/${vertexFormat}/${offsetUnits}/${offsetFactor}`;
}

/**
 * The key of the hidden draw of the create command whose id is at `a` in `words`, or which a listed
 * command holds with a zero id there.
 */
export function warmKeyOf(words: Uint32Array, a: number): string {
	return warmDrawKey(
		words[a + 1] as number,
		words[a + 2] as number,
		programRole(words, a),
		words[a + 3] as number,
		words[a + 4] as number,
		words[a + 5] as number,
		words[a + 6] as number,
		words[a + 7] as number,
		words[a + 8] as number,
		words[a + 9] as number,
	);
}
