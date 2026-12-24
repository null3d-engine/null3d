// A file of its own, so a thread that only throws or tests the error does not take in the loader of the
// engine's shaders.

/** The error for a shader file that did not load, which a pipeline needs. Its cause is the load's. */
export class ShaderLoadError extends Error {
	constructor(
		readonly reason: unknown,
		message: string,
	) {
		super(message, { cause: reason });
		this.name = 'ShaderLoadError';
	}
}
