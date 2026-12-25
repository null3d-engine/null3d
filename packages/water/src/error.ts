// The error that every part of the water add-on throws.

/** An error of the water add-on's own. */
export function error(message: string): Error {
	const error = new Error(`@null3d/water: ${message}`);
	error.name = 'WaterError';
	return error;
}
