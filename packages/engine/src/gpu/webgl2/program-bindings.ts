// The binding slots, program roles and program keys of the WebGL2 backend. The hidden draws read
// them without loading the program compiler or the shader tables.

import { FORMAT_R8_UNORM } from '../../generated/gpu';
import { cloudsOnly } from '../build-kinds';

/**
 * The first slot of each bind group. A slot is a uniform block binding point, a sampler's place and
 * the place where a bind group leaves a texture, and each binding of a group takes its group's
 * first slot plus its binding number.
 */
const GROUP_BASES = Uint8Array.of(0, 16, 24, 34, 52);

/** The fewest uniform block binding points that a WebGL2 context has. */
export const MIN_UNIFORM_BLOCK_SLOTS = 24;

/**
 * The texture unit that texture uploads and copies use, apart from the units that programs read:
 * the last of the 32 that every WebGL2 context has.
 */
export const UPLOAD_UNIT = 31;

/**
 * The fewest texture units that a WebGL2 context gives each shader stage. A program whose stage
 * reads more would fail to link on some devices.
 */
export const MIN_STAGE_TEXTURE_UNITS = 16;

/** The sampler slot of a texture that a shader reads with `texelFetch`, which needs no sampler. */
export const NO_SAMPLER = -1;

/** The slot of a binding of a bind group: its texture unit, uniform block binding point or sampler's place. */
export function slotOf(group: number, binding: number): number {
	return (GROUP_BASES[group] as number) + binding;
}

/**
 * What a program draws in place of its template's shading. A `mask` draws the depth prepass's surface
 * term, the bounce light's diffuse share: the template's own mask build where it has one, else the
 * prepass fragment that writes one. The `clouds` program shades a surface that takes the shadows of
 * the sky's clouds and no other.
 */
export type ProgramRole = 'mask' | 'clouds' | undefined;

/** The role of the program of a create command whose operands start with its id at `a`. */
export function programRole(words: Uint32Array, a: number): ProgramRole {
	// The bounce light's surface term is the one `r8unorm` color target that a mesh template draws.
	if (words[a + 3] === FORMAT_R8_UNORM) return 'mask';
	return cloudsOnly(words[a + 2] as number, words[a + 6] as number) ? 'clouds' : undefined;
}

/** The key of a program among the programs of a backend's pipelines. */
export function programKey(template: number, permutation: number, role: ProgramRole): string {
	return `${template} ${permutation}${role ? ` ${role}` : ''}`;
}
