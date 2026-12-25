// How fast water takes each color out of the light that runs through it.
import { type ColorInput, color } from '@null3d/engine';

/** The shortest distance over which the water may take its tint, in meters. */
const SHORTEST_ATTENUATION = 1e-6;

/**
 * The rate for each meter at which water that keeps `tint` after `distance` meters takes a color out,
 * refused when the distance is too short for the shader to hold the rate.
 */
export function absorption(tint: ColorInput, distance: number): [number, number, number] {
	if (distance > 0 && distance < SHORTEST_ATTENUATION)
		throw new Error(
			`@null3d/water: attenuationDistance needs ${SHORTEST_ATTENUATION} meters or more`,
		);
	const kept: [number, number, number] =
		typeof tint === 'object' ? [tint[0], tint[1], tint[2]] : color.fromHex([0, 0, 0], tint);
	// Water with no distance absorbs nothing, as in the engine's own volume.
	return kept.map((part) =>
		distance > 0 ? -Math.log(Math.max(part, 1e-6)) / distance : 0,
	) as typeof kept;
}
