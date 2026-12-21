// Stands in for the engine's entry in the closing test's game, which opens no scene. The native build
// wraps this function, and the host test then needs no compiled shaders.

/** Refuses a scene. */
export function createEngine(): never {
	throw new Error('the closing test opens no scene');
}
