// The shader store host service, web side. A browser has no app shader store to ask.

/** What the engine asks the app's shader store at a start. */
export interface ShaderStoreHost {
	/** True when the previous start read kept shaders and ended as a fault the guard saw. */
	startReadOldPieces(): boolean;
	/** Asks this start's store to read nothing and write nothing. */
	readNothing(): void;
}

/** The shader store host, or undefined where the host keeps none. */
export function shaderStore(): ShaderStoreHost | undefined {
	return undefined;
}
