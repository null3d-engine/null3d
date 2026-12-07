// Which parts of a standard material carry its color: a diffuse part, which scatters light in the
// material's color, and a colored reflection, which a metal tints with its color. A dielectric's
// reflection takes no color of its own, so it carries none. The scene's lighting report counts a
// source of light only where it reaches one of these parts. The helper reads the values that the
// shader reads, from the material's row in the engine core.

import {
	MATERIAL_PARAM_COLOR,
	MATERIAL_PARAM_METALNESS,
	SHADING_LINE_LIT,
	SHADING_LIT,
} from '../generated/core';
import type { Material } from './resources';

/** The material has a diffuse part: its color is above black, and not all of it is metal. */
export const MATERIAL_PART_DIFFUSE = 1;
/** The material has a colored reflection: its color is above black, and its metalness above 0. */
export const MATERIAL_PART_REFLECTION = 2;

/**
 * The parts of `material` that carry its color, as the bits `MATERIAL_PART_DIFFUSE` and
 * `MATERIAL_PART_REFLECTION`. A metalness map scales the metalness factor texel by texel, so a
 * material with one has a diffuse part at any factor. A material with a black color has neither
 * part, so it shows only an uncolored reflection. 0 for a material that is not live, and for one
 * whose shading is not the standard lit shading.
 */
export function materialParts(material: Material): number {
	if (!material.live) return 0;
	const { shading } = material;
	if (shading !== SHADING_LIT && shading !== SHADING_LINE_LIT) return 0;
	const { core } = material;
	const address = core.glue.materialRow(material.id);
	if (address === 0) return 0;
	return partsOfRow(core.heap(Float32Array), address >>> 2, material);
}

/**
 * The parts of `material`, as `materialParts` gives them, from its row at float `row` of `heap`,
 * which a caller that reads other values of the row has already found.
 */
export function partsOfRow(heap: Float32Array, row: number, material: Material): number {
	const color = Math.max(
		heap[row + MATERIAL_PARAM_COLOR] as number,
		heap[row + MATERIAL_PARAM_COLOR + 1] as number,
		heap[row + MATERIAL_PARAM_COLOR + 2] as number,
	);
	if (!(color > 0)) return 0;
	const metalness = heap[row + MATERIAL_PARAM_METALNESS] as number;
	const mapped = material.mapState?.options.metalnessRoughnessMap !== undefined;
	let parts = 0;
	if (metalness < 1 || mapped) parts |= MATERIAL_PART_DIFFUSE;
	if (metalness > 0) parts |= MATERIAL_PART_REFLECTION;
	return parts;
}
