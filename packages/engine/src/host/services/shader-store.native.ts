// The shader store host service, native side. The hooks come from the app's native store.

import { nativeHostHooks } from '../native-hooks';

/** What the engine asks the app's shader store at a start. */
export interface ShaderStoreHost {
	/** True when the previous start read kept shaders and ended as a fault the guard saw. */
	startReadOldPieces(): boolean;
	/** Asks this start's store to read nothing and write nothing. */
	readNothing(): void;
}

/** The shader store host, or undefined on a host that keeps none. */
export function shaderStore(): ShaderStoreHost | undefined {
	const hooks = nativeHostHooks();
	if (
		hooks === undefined ||
		(typeof hooks.shaderStoreStartReadOldPieces !== 'function' &&
			typeof hooks.shaderStoreReadNothing !== 'function')
	)
		return undefined;
	return {
		startReadOldPieces: () => hooks.shaderStoreStartReadOldPieces?.() === true,
		readNothing: () => hooks.shaderStoreReadNothing?.(),
	};
}
